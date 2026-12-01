-- Migration 0017: Architectural audit corrections
-- 1. Support NFO and MCX derivatives in ref.instrument: replace unique constraint with NULLS NOT DISTINCT
alter table ref.instrument drop constraint if exists uq_instrument_symbol;
alter table ref.instrument add constraint uq_instrument_symbol
  unique nulls not distinct (exchange_id, symbol, series, expiry_date, strike_price, option_type);

-- 2. Add open, high, low, and 5-day and 10-day volume SMAs to an.indicator_snapshot
alter table an.indicator_snapshot
  add column if not exists open numeric(18,4) not null default 0,
  add column if not exists high numeric(18,4) not null default 0,
  add column if not exists low numeric(18,4) not null default 0,
  add column if not exists avg_volume_5 numeric(20,2),
  add column if not exists avg_volume_10 numeric(20,2);

-- 2b. Add delivery and derivatives metrics to md.market_bar_history
alter table md.market_bar_history
  add column if not exists delivery_volume bigint,
  add column if not exists delivery_pct numeric(9,4),
  add column if not exists open_interest bigint,
  add column if not exists turnover numeric(24,4);

-- 3. Create incremental indicator state table to eliminate IIR truncation drift
create table if not exists an.indicator_state (
  instrument_id   uuid not null references ref.instrument(id) on delete cascade,
  timeframe       text not null references ref.timeframe(code) on delete restrict,
  as_of_bucket    timestamptz not null,
  indicator_code  text not null,
  params_hash     text not null,
  state_data      jsonb not null,
  updated_at      timestamptz not null default now(),
  primary key (instrument_id, timeframe, indicator_code, params_hash)
);

-- 4. Create dashboard cache read-model table
create table if not exists md.dashboard_cache (
  id            uuid primary key default gen_random_uuid(),
  session_date  date not null,
  exchange_code text not null,
  payload       jsonb not null,
  generated_at  timestamptz not null default now(),
  constraint uq_dashboard_cache unique (session_date, exchange_code)
);
create index if not exists ix_dashboard_cache_date on md.dashboard_cache (session_date desc);

-- 5. Create 64-bit advisory lock key generator
create or replace function ops.lock_key_64(lock_key text)
returns bigint as $$
begin
  return ('x' || substr(encode(digest(lock_key, 'sha256'), 'hex'), 1, 16))::bit(64)::bigint;
end;
$$ language plpgsql immutable strict;

-- 6. Grant permissions on new tables to application roles
grant select, insert, update, delete on table an.indicator_state to tradesoft_app;
grant select, insert, update, delete on table md.dashboard_cache to tradesoft_app;
grant select on table an.indicator_state to tradesoft_readonly;
grant select on table md.dashboard_cache to tradesoft_readonly;
