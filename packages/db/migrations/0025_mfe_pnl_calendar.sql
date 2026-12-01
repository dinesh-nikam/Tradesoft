-- TradeSoft: MFE/MAE + exit efficiency + realized P&L calendar support.

alter table trd.completed_trade
  add column if not exists mfe numeric(18,4),
  add column if not exists mae numeric(18,4),
  add column if not exists exit_efficiency numeric(9,4),
  add column if not exists mfe_computed_at timestamptz;