-- TradeSoft V2: alert-only signal layer (no execution).

create table trd.alert_rule (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references iam.app_user(id) on delete cascade,
  symbol        text not null,
  condition     text not null,
  threshold     numeric(18,4) not null,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint ck_alert_condition check (condition in
    ('PRICE_ABOVE','PRICE_BELOW','CHANGE_PCT_ABOVE','CHANGE_PCT_BELOW','RSI_ABOVE','RSI_BELOW','VOLUME_SPIKE'))
);

create table trd.alert_event (
  id            uuid primary key default gen_random_uuid(),
  rule_id       uuid not null references trd.alert_rule(id) on delete cascade,
  user_id       uuid not null references iam.app_user(id) on delete cascade,
  symbol        text not null,
  triggered_at  timestamptz not null default now(),
  payload       jsonb not null default '{}',
  acknowledged  boolean not null default false
);
create index ix_alert_event_user on trd.alert_event (user_id, triggered_at desc);