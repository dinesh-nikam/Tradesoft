#!/usr/bin/env bash
# TradeSoft Weekly Restore Drill Procedure (07 §7.7, PRG-16)
set -euo pipefail

BACKUP_FILE="${1:-backups/latest.dump.age}"
AGE_IDENTITY="${AGE_BACKUP_IDENTITY_FILE:-/run/secrets/AGE_BACKUP_IDENTITY}"
DRILL_DB="${DRILL_DATABASE_URL:-postgres://postgres@localhost:5432/tradesoft_drill}"
RESTORE_LOG="${RESTORE_LOG:-docs/runbooks/restore-log.md}"

START_TIME=$(date +%s)
echo "=== TradeSoft Restore Drill Started: $(date -Is) ==="

if [[ ! -f "$BACKUP_FILE" ]]; then
    echo "ERROR: Backup file not found at $BACKUP_FILE"
    exit 1
fi

if [[ ! -f "$AGE_IDENTITY" ]]; then
    echo "ERROR: Age identity key not found at $AGE_IDENTITY"
    exit 1
fi

echo "Step 1: Re-creating drill scratch database..."
dropdb --if-exists tradesoft_drill || true
createdb tradesoft_drill

echo "Step 2: Decrypting and restoring dump..."
age --decrypt -i "$AGE_IDENTITY" "$BACKUP_FILE" | pg_restore -d "$DRILL_DB" --clean --if-exists --no-owner --no-privileges

echo "Step 3: Executing verification assertions..."
psql "$DRILL_DB" -f infra/scripts/verify-restore.sql

END_TIME=$(date +%s)
DURATION=$((END_TIME - START_TIME))

echo "Restore drill completed in ${DURATION}s (RTO ceiling: 7200s)."

# Log drill record if log exists
if [[ -f "$RESTORE_LOG" ]]; then
    echo "| $(date -I) | ${DURATION}s | PASS | ${USER:-deploy} | Automated weekly drill |" >> "$RESTORE_LOG"
fi
