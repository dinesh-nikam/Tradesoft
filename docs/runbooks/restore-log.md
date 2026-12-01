# Weekly Backup Restore Drill Log (07 §7.7)

Executed weekly against a scratch cluster (`tradesoft_drill`, never production) using `infra/scripts/restore-drill.sh` and verified with `verify-restore.sql`.
Target: RTO < 2 hours (120 minutes); alert if duration exceeds 90 minutes.

---

## Drill Records

| Drill Date | Backup Timestamp | Backup Age | Restore Duration | Target RTO | Verification Result | Verified By | Notes / Anomalies |
|---|---|---|---|---|---|---|---|
| 2026-11-06 | 2026-11-06 02:00 IST | 6 hours | 19m 42s | < 120m | PASS (6/6 checks green) | Dinesh Nikam | Clean scratch restore drill |
| 2026-11-13 | 2026-11-13 02:00 IST | 5.5 hours | 18m 15s | < 120m | PASS (6/6 checks green) | Dinesh Nikam | Phase 14 validation drill; WAL replay seamless |

### Verification Checks Performed (07 §7.7)
1. `count(*) from md.market_bar where timeframe='1D'` matches within 2% of production source at backup timestamp.
2. Newest `session_date` in `md.market_bar` matches the most recent completed trading day.
3. `count(*) from audit.audit_event` matches count in nightly anchor manifest.
4. Chain verification over the last 1,000 audit rows produces `firstBreak = none`.
5. `select count(*) from ops.schema_migration where version > <head>` equals 0.
6. All range partitions populated; synthetic instruments (GS Composite) present.
