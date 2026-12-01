-- TradeSoft: due schedule for the alert-only signal evaluator.
-- 0028 is occupied by the backtest/research schema, so this is the next sequential version.
-- The job reads stored snapshots and writes trd.alert_event only; it never touches market_bar.

insert into ops.job_schedule (code, job_type, queue, cron, timezone, payload, is_enabled, next_run_at)
values (
  'alerts.evaluate_signals.daily',
  'alerts.evaluate_signals',
  'maintenance',
  '45 16 * * 1-5',
  'Asia/Kolkata',
  '{}'::jsonb,
  true,
  now()
)
on conflict (code) do nothing;
