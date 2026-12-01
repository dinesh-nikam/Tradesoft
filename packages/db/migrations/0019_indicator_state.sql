-- Migration 0019: Recursive filter continuity indicator state table (04 §1.6.1, 02 §5.4)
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

-- Ensure an.indicator_snapshot columns match 02 §5.4 (open, high, low, avg_volume_5, avg_volume_10)
alter table an.indicator_snapshot
  add column if not exists open numeric(18,4) not null default 0,
  add column if not exists high numeric(18,4) not null default 0,
  add column if not exists low numeric(18,4) not null default 0,
  add column if not exists avg_volume_5 numeric(20,2),
  add column if not exists avg_volume_10 numeric(20,2);

