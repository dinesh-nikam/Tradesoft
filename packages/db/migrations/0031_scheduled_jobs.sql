-- TradeSoft: weekly cross-check schedule.
-- 0029 already seeds the post-EOD alert evaluator and 0030 is the alert dedupe table, so this is the next
-- sequential version. The job compares stored bars against the external reference set and writes findings
-- only; it never touches md.market_bar.
-- next_run_at stays null so the first fire is the next Saturday window, not a catch-up of past weeks.
-- The handler falls back to the last completed session when the scheduled date has no bars (weekend/holiday),
-- so a Saturday schedule is safe; this job never writes to md.market_bar.

insert into ops.job_schedule (code, job_type, queue, cron, timezone, payload, is_enabled, next_run_at)
values (
  'analytics.cross_check_external.weekly',
  'analytics.cross_check_external',
  'maintenance',
  '30 18 * * 6',
  'Asia/Kolkata',
  '{}'::jsonb,
  true,
  null
)
on conflict (code) do nothing;
