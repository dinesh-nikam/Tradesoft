-- 0037: Read-only broker demat holdings and mutual fund holdings snapshots

create table exec.broker_holding (
  holding_id            uuid primary key default gen_random_uuid(),
  broker_adapter_id     text not null,
  exchange              text not null,
  tradingsymbol         text not null,
  isin                  text null,
  product               text not null default 'CNC',
  instrument_id         uuid null references ref.instrument(id) on delete set null,
  quantity              numeric(20,6) not null,
  t1_quantity           numeric(20,6) not null default 0,
  authorised_quantity   numeric(20,6) not null default 0,
  collateral_quantity   numeric(20,6) not null default 0,
  average_price         numeric(20,6) not null default 0,
  last_price            numeric(20,6) not null default 0,
  close_price           numeric(20,6) not null default 0,
  pnl                   numeric(20,6) not null default 0,
  day_change            numeric(20,6) not null default 0,
  day_change_pct        numeric(12,4) not null default 0,
  synced_at             timestamptz not null default now()
);

create unique index uq_exec_broker_holding_symbol
  on exec.broker_holding (broker_adapter_id, exchange, tradingsymbol);
create index idx_exec_broker_holding_synced
  on exec.broker_holding (broker_adapter_id, synced_at desc);

create table exec.mf_holding (
  mf_holding_id         uuid primary key default gen_random_uuid(),
  broker_adapter_id     text not null,
  folio                 text not null,
  tradingsymbol         text not null,
  fund_name             text not null,
  quantity              numeric(20,6) not null,
  average_price         numeric(20,6) not null default 0,
  last_price            numeric(20,6) not null default 0,
  pnl                   numeric(20,6) not null default 0,
  last_price_date       date null,
  synced_at             timestamptz not null default now()
);

create unique index uq_exec_mf_holding_folio_symbol
  on exec.mf_holding (broker_adapter_id, folio, tradingsymbol);
create index idx_exec_mf_holding_synced
  on exec.mf_holding (broker_adapter_id, synced_at desc);

grant select, insert, update, delete on exec.broker_holding, exec.mf_holding to tradesoft_app;
grant select on exec.broker_holding, exec.mf_holding to tradesoft_readonly;
