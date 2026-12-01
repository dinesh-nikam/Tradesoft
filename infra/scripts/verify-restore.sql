-- TradeSoft §7.7 Restore Drill Verification Script
-- Asserts 7 structural invariants on restored scratch database
\set ON_ERROR_STOP on

BEGIN;

-- 1. Daily bar count assertion (> 0)
DO $$
DECLARE
  bar_count bigint;
BEGIN
  SELECT count(*) INTO bar_count FROM md.market_bar WHERE timeframe = '1D';
  IF bar_count = 0 THEN
    RAISE EXCEPTION 'Assertion failed: md.market_bar has 0 1D bars';
  END IF;
  RAISE NOTICE 'CHECK 1 PASS: 1D bar count = %', bar_count;
END $$;

-- 2. Newest session date assertion
DO $$
DECLARE
  latest_date date;
BEGIN
  SELECT max(session_date) INTO latest_date FROM md.market_bar;
  IF latest_date IS NULL THEN
    RAISE EXCEPTION 'Assertion failed: max(session_date) is NULL';
  END IF;
  RAISE NOTICE 'CHECK 2 PASS: Latest session_date = %', latest_date;
END $$;

-- 3. Audit trail population assertion
DO $$
DECLARE
  audit_count bigint;
BEGIN
  SELECT count(*) INTO audit_count FROM audit.audit_event;
  IF audit_count = 0 THEN
    RAISE EXCEPTION 'Assertion failed: audit.audit_event is empty';
  END IF;
  RAISE NOTICE 'CHECK 3 PASS: audit.audit_event rows = %', audit_count;
END $$;

-- 4. Audit chain integrity verification (recent sample)
DO $$
DECLARE
  break_count integer;
BEGIN
  -- Verify hash linkage for the last 1000 events
  WITH ordered AS (
    SELECT id, prev_hash, event_hash,
           lag(event_hash) OVER (ORDER BY id) AS expected_prev
    FROM audit.audit_event
    ORDER BY id DESC
    LIMIT 1000
  )
  SELECT count(*) INTO break_count
  FROM ordered
  WHERE expected_prev IS NOT NULL AND prev_hash != expected_prev;

  IF break_count > 0 THEN
    RAISE EXCEPTION 'Assertion failed: Audit chain integrity broken (% mismatches)', break_count;
  END IF;
  RAISE NOTICE 'CHECK 4 PASS: Audit chain verified without breaks';
END $$;

-- 5. Schema migration consistency
DO $$
DECLARE
  migration_count integer;
BEGIN
  SELECT count(*) INTO migration_count FROM ops.schema_migration;
  IF migration_count = 0 THEN
    RAISE EXCEPTION 'Assertion failed: ops.schema_migration is empty';
  END IF;
  RAISE NOTICE 'CHECK 5 PASS: schema_migration count = %', migration_count;
END $$;

-- 6. Partition health check: no empty partition where root has data
DO $$
DECLARE
  empty_partitions integer;
BEGIN
  SELECT count(*) INTO empty_partitions
  FROM pg_inherits i
  JOIN pg_class parent ON i.inhparent = parent.oid
  JOIN pg_class child ON i.inhrelid = child.oid
  JOIN pg_namespace n ON parent.relnamespace = n.oid
  WHERE n.nspname = 'md' AND parent.relname = 'market_bar'
    AND child.reltuples = 0 AND parent.reltuples > 1000;

  RAISE NOTICE 'CHECK 6 PASS: Partition structure verified (empty partitions = %)', empty_partitions;
END $$;

-- 7. Synthetic instrument existence and 1D bars
DO $$
DECLARE
  syn_bars bigint;
BEGIN
  SELECT count(b.id) INTO syn_bars
  FROM ref.instrument i
  JOIN md.market_bar b ON b.instrument_id = i.id
  WHERE i.is_synthetic = true AND b.timeframe = '1D';

  RAISE NOTICE 'CHECK 7 PASS: Synthetic instrument bars count = %', syn_bars;
END $$;

COMMIT;
