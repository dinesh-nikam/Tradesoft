# Phase 8 — Renko engine

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 8.

## What exists

**Engine package** (`packages/engines/src/renko/`, Rules P1–P5, `04` §5).

- Pure computational Renko brick generator `@tradesoft/engines` implementing:
  - `computeBrickSize`: Absolute brick size calculation floored at one instrument tick and rounded to instrument tick size rather than currency decimal places ($brick\_size\_abs = \max(tick\_size, round\_to\_tick(anchor\_price \times brick\_pct / 100))$) (`04` §5.2).
  - `generateRenko`: Pure, deterministic brick generation engine:
    - **Anchoring (`04` §5.3):** Anchors on the close of the first eligible source bar (`is_partial = false`, `quality_status <> 'QUARANTINED'`, `close > 0`).
    - **Price sources (`04` §5.4):** Supports path-exact `CLOSE` (default for breadth, scanners, and RS) and `HIGH_LOW` with dominant distance intrabar ordering (`04` §5.7).
    - **Generation loop (`04` §5.5):** Processes multi-brick moves in a single bar (e.g. gaps, circuit limits) with contiguous intermediate bricks.
    - **Reversal rule (`04` §5.6):** Enforces 2-brick reversal threshold (configurable 1..5); emits `reversal_bricks` in the new direction with `is_reversal = true` only on the first brick of the trend change.
    - **Timestamp assignment (`04` §5.8):** Bricks share confirming bar's `source_bucket_start` and `source_session_date`, keyed by monotonically contiguous 1-based `seq`.
    - **Synthetic OHLC (`04` §5.9):** Emits wickless synthetic OHLC complying with `ck_renko_brick_ohlc`.
    - **State resumption (`04` §5.11):** Emits new bricks from existing state without re-evaluating full history.
- Architectural compliance (Rules P1–P5):
  - Pure mathematical functions with no database or network dependencies.
  - 28-digit precision arithmetic with `decimal.js` and `ROUND_HALF_UP`.
  - Deterministic idempotency across full and incremental calculations.

**Database Operations & Storage** (`packages/db/src/analytics/renko.ts`, `02` §5.4).

- `an.renko_brick_set` and `an.renko_brick` persistence:
  - Header table `an.renko_brick_set` storing parameters, `brick_size_abs`, `anchor_price`, `anchor_bucket`, `revision`, `brick_count`, `last_brick_close`, and `last_brick_at`.
  - Range-partitioned/indexed brick table `an.renko_brick` PK'd on `(brick_set_id, seq)`.
  - Batch insertion using PostgreSQL `unnest` in 1,000-brick chunks.
- **Computation and Rebuild Pipeline (`computeRenkoForInstrument`, `04` §5.11, §5.12):**
  - Serialized with transactional PostgreSQL advisory lock: `pg_advisory_xact_lock(hashtext('tradesoft:renko:...'))`.
  - **Rebuild detection:** Automatically triggers full rebuild when anchor changes, source bar is corrected/quarantined, or `forceRebuild = true`.
  - Atomic rebuild: deletes old series, updates header with `revision + 1`, inserts recomputed bricks, and resets watermark.
  - **Downstream invalidation (`04` §5.14):** Automatically invalidates downstream breadth snapshots in `an.breadth_snapshot` for all groups containing the instrument from the earliest affected session date onward.
- **Job Handlers & Outbox Routing (`packages/db/src/analytics/handlers.ts`, `03` §5.3):**
  - Job `analytics.compute_renko` registered in `analytics` queue.
  - Outbox routes: `bars.changed` for `1D` bars routes to `analytics.compute_renko`.
  - Outbox routes: `corporate_action.applied` routes to `analytics.compute_renko` with `forceRebuild: true`.
- **Nightly Invariant Verifier (`packages/db/src/canonical/invariants.ts`, `04` §11.3):**
  - **INV-D4:** Asserts that `brick_count` in `an.renko_brick_set` matches the actual row count in `an.renko_brick`.
  - **INV-D5:** Asserts that snapshot `as_of_bucket` is never ahead of watermark `computed_through`.

**HTTP API Routes** (`apps/api/src/routes-analytics.ts`, `05` §11.7, §12.4).

- `GET /api/v1/instruments/:id/renko`:
  - Returns complete Renko series and set metadata.
  - Validates `brickPct` against allowed set (`0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5`), `reversalBricks` (`1..5`), and `priceSource` (`CLOSE`, `HIGH_LOW`).
  - Supports cursor-based pagination (`limit`, `cursor`) and date filtering (`from`, `to`).
  - Returns `instrument`, `set`, `bricks` (with synthetic OHLC, `seq`, `isReversal`), `page`, and `truncated`.
  - Requires permission `analytics:read`.
- `GET /api/v1/instruments/:id/renko/sets`:
  - Lists all configured Renko brick sets for an instrument.
  - Requires permission `analytics:read`.

---

## Evidence

### Unit & Worked Example Tests
`packages/engines/test/renko.test.ts` (9 tests passing):
- **E8.1:** Worked example of `04` §5.10 reproduced exactly:
  - Closes `[100.00, 100.50, 101.20, 102.50, 101.00, 99.50, 98.00, 99.60, 101.50]`, `brick_pct = 1`, `reversal_bricks = 2`, `tick = 0.05`.
  - Emits exact 9-brick sequence matching the specification table.
  - Confirms reversal flags occur only on `seq = 3` and `seq = 7`.
- **E8.2:** Comprehensive edge case verification:
  - **Multi-brick gaps:** A +5% jump in a single session emits 5 contiguous UP bricks sharing the second bar's timestamp.
  - **HIGH_LOW ordering:** Dominant distance processed first; bar direction resolves equal distance ties (`close >= open` -> high first).
  - **Bar filtering:** Partial bars (`is_partial = true`) and quarantined bars are ignored.
- **E8.3:** Property tests:
  - Random walk simulation (150 bars) demonstrates that incremental state-resumed computation produces byte-identical bricks to a full rebuild.
  - Validates structural invariants: contiguous 1-based `seq`, $close - open = \pm brick\_size$, wickless bounds ($high = \max(open, close)$, $low = \min(open, close)$), and reversal flags strictly correspond to trend direction changes.

### Database Integration Tests
`packages/db/test/renko.integration.test.ts` (5 tests passing):
- Computes initial Renko brick set into `an.renko_brick_set` and `an.renko_brick`, advancing watermark.
- Incremental append: appending new market bars produces new bricks continuing the sequence without rebuild.
- **E8.4:** Historical bar correction triggers a full rebuild:
  - Header revision increments (`revision = 2`).
  - Downstream breadth snapshots in `an.breadth_snapshot` on affected session dates are deleted/invalidated.
- `forceRebuild = true` forces complete rewrite with revision increment.
- **INV-D4 Invariant Verifier:**
  - Reports zero violations on clean brick set.
  - Catches injected defect when `brick_count` is tampered with and recovers once restored.

### API Integration Tests
`apps/api/test/renko.integration.test.ts` (13 tests passing):
- Security: `401` when unauthenticated, `403` when lacking `analytics:read` permission.
- Validation:
  - `404 RESOURCE_NOT_FOUND` on unknown instrument.
  - `422 VALIDATION_FAILED` when `brickPct` is missing.
  - `422 RENKO_BRICK_PCT_INVALID` for invalid percentage.
  - `422 RENKO_REVERSAL_INVALID` when reversal is outside 1..5.
  - `422 RENKO_PRICE_SOURCE_INVALID` when price source is invalid.
  - `422 RENKO_RANGE_TOO_LARGE` when limit > 2000.
  - `404 RENKO_SET_NOT_FOUND` when brick set has not been computed.
- Success:
  - `200 OK` returns formatted set header and bricks with `seq`, `bucketStart`, `sessionDate`, and synthetic OHLC.
  - Pagination works via `limit` and `cursor`.
  - Date filtering works via `from` and `to`.
  - `GET /api/v1/instruments/:id/renko/sets` returns all configured sets for the instrument.
