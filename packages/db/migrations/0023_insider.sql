-- TradeSoft V2: insider/promoter transaction tracking (read-only analytics).

create table trd.insider_transaction (
  id                uuid primary key default gen_random_uuid(),
  instrument_symbol text not null,
  person_name       text not null,
  person_role       text not null,
  transaction_type  text not null,
  quantity          numeric(18,4) not null,
  price             numeric(18,4),
  transaction_date  date not null,
  disclosure_source text,
  disclosure_url    text,
  created_at        timestamptz not null default now(),
  constraint ck_insider_txn_type check (transaction_type in ('BUY','SELL','PLEDGE','UNPLEDGE','GIFT'))
);
create index ix_insider_symbol on trd.insider_transaction (instrument_symbol, transaction_date desc);