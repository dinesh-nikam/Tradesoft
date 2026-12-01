-- TradeSoft V2: trade journal overlay.

create table trd.trade_journal_entry (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references iam.app_user(id) on delete cascade,
  trade_id          uuid references trd.completed_trade(id) on delete cascade,
  instrument_symbol text,
  entry_timestamp   timestamptz,
  thesis            text,
  entry_reasoning   text,
  risk_plan         text,
  exit_reasoning    text,
  post_trade_review text,
  tags              text[],
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index ix_trd_journal_user on trd.trade_journal_entry (user_id, created_at desc);
create index ix_trd_journal_trade on trd.trade_journal_entry (trade_id);