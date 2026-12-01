#!/usr/bin/env bash
# TradeSoft Database Anonymisation Script (07 §3.3)
# Produces an anonymised staging subset from a database dump.
set -euo pipefail

SOURCE_DB="${1:-tradesoft}"
TARGET_DUMP="${2:-staging-anonymised.dump}"

echo "=== Anonymising database: $SOURCE_DB ==="

psql "$SOURCE_DB" <<'SQL'
BEGIN;

-- 1. Anonymise IAM users: synthetic email, reset password hash, strip MFA
UPDATE iam.app_user
SET email = 'user_' || id || '@tradesoft.staging.local',
    password_hash = '$argon2id$v=19$m=65536,t=3,p=4$stagingdummyhashplaceholder000000000000000000000000',
    mfa_enabled = false,
    totp_secret_ct = null;

-- 2. Clear user sessions and refresh tokens
DELETE FROM iam.refresh_token;

-- 3. Truncate audit log to last 30 days
DELETE FROM audit.audit_event
WHERE created_at < NOW() - INTERVAL '30 days';

COMMIT;
SQL

echo "Exporting anonymised database dump to $TARGET_DUMP..."
pg_dump --format=custom "$SOURCE_DB" > "$TARGET_DUMP"

echo "Anonymisation complete."
