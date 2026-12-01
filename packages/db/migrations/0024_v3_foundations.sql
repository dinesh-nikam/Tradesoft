-- TradeSoft V3 foundations (scaffold; full engines deferred).

create table trd.earnings_call (
  id                uuid primary key default gen_random_uuid(),
  instrument_symbol text not null,
  call_date         date not null,
  transcript        text,
  sentiment_score   numeric(9,4),
  key_topics        text[],
  created_at        timestamptz not null default now()
);
create index ix_earnings_symbol on trd.earnings_call (instrument_symbol, call_date desc);

create table trd.dark_pool_print (
  id                uuid primary key default gen_random_uuid(),
  instrument_symbol text not null,
  print_timestamp   timestamptz not null,
  quantity          numeric(18,4) not null,
  price             numeric(18,4) not null,
  venue             text,
  created_at        timestamptz not null default now()
);
create index ix_darkpool_symbol on trd.dark_pool_print (instrument_symbol, print_timestamp desc);

create table trd.dealer_gamma (
  id                uuid primary key default gen_random_uuid(),
  instrument_symbol text not null,
  as_of_date        date not null,
  strike            numeric(18,4) not null,
  gamma_exposure    numeric(24,4) not null,
  dealer_position   text not null,
  created_at        timestamptz not null default now(),
  constraint ck_dealer_position check (dealer_position in ('LONG','SHORT'))
);
create index ix_dealer_gamma_symbol on trd.dealer_gamma (instrument_symbol, as_of_date, strike);

create table trd.coach_cohort (
  id            uuid primary key default gen_random_uuid(),
  coach_user_id uuid not null references iam.app_user(id) on delete cascade,
  name          text not null,
  description   text,
  created_at    timestamptz not null default now()
);

create table trd.cohort_member (
  cohort_id uuid not null references trd.coach_cohort(id) on delete cascade,
  user_id   uuid not null references iam.app_user(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (cohort_id, user_id)
);