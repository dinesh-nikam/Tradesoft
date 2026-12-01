# UAT Navigation Script — All TradeSoft Surfaces

Document: `docs/release/uat-navigation-script.md`  
Specification: `docs/architecture/08-implementation-plan.md` §4 Phase 13, `docs/architecture/07-operations.md` §13.5 PRG-26.  
Purpose: Operational acceptance script executed by a named analyst against staging covering every navigation surface prior to production gate sign-off.

---

## 1. Test Overview & Prerequisites

- **Environment:** Staging (`https://staging.tradesoft.internal` or local staging deployment).
- **Required Roles:** `ANALYST` (for analytical workspaces) and `ADMIN` (for data management and administrative surfaces).
- **Data Prerequisite:** At least 20 trading sessions of ingested, validated, and reconciled market data with indicator snapshots, Renko brick sets, sector breadth, and relative strength computed.

---

## 2. Navigation Surface Verification Steps

### Surface 1: Dashboard (`/dashboard`)
- **Permission:** `dashboard:read`
- **Actions:**
  1. Navigate to `/dashboard`.
  2. Verify top data-age badge displays the latest settled session date (`asOfDate`), completion status (`COMPLETE` or `PARTIAL`), and pipeline timestamp.
  3. Verify Benchmark Index cards (NIFTY 50, BANK NIFTY) display latest close, point change, change percentage, and 52-week high/low range. Click benchmark to launch chart.
  4. Verify Monitored Universe and Market Breadth KPI summary metric cards agree with the single `asOfDate`.
  5. Toggle Session Movers tabs: **Gainers**, **Losers**, **Volume Leaders**. Verify sorted rankings and deterministic tie-breaking.
  6. In Session Movers, click the Candlestick chart icon and Renko chart icon on a constituent row; verify navigation directly into `/charts` and `/renko`.
  7. Filter the Sector Performance table with inline search input; verify matching rows and advance/decline ratios.
  8. Click Quick Navigation buttons into Price Terminal, Scanners, Breadth, and RS Matrix.
- **Pass Criteria:** Response returns in $< 300\text{ ms}$; all widgets strictly agree with the single `asOfDate` (05 Q-05-02); no live intraday claims.

---

### Surface 2: Markets & Instrument Directory (`/markets`)
- **Permission:** `instrument:read`
- **Actions:**
  1. Navigate to `/markets`.
  2. Search by ticker symbol (e.g. `RELIANCE`, `TCS`, `INFY`) and company name.
  3. Switch exchange filter between `NSE`, `BSE`, `MCX`.
  4. View active listings, status indicators (`ACTIVE`, `SUSPENDED`, `DELISTED`), tick sizes, and lot sizes.
  5. Click symbol row to open chart workspace.
- **Pass Criteria:** Instant client-side search; exact ticker resolution including historical alias mappings.

---

### Surface 3: Chart Workspace — Candlestick View (`/charts`)
- **Permission:** `chart:read`
- **Actions:**
  1. Navigate to `/charts` with instrument (e.g. `RELIANCE`).
  2. Switch timeframe intervals: `15m`, `60m`, `75m`, `120m`, `240m`, `1D`, `1W`, `1M`. Verify no session crossing.
  3. Toggle indicator overlays: `SMA 20`, `SMA 50`, `SMA 200`, `EMA 20`, `EMA 50`, `Bollinger Bands (20, 2)`.
  4. Toggle lower oscillator panes: `RSI (14)`, `ADX / DMI (14)`, `Volume + 20-day Average`.
  5. Toggle price adjustment between `ADJUSTED` and `RAW`. Verify that attempting `RAW` + indicators is rejected with catalogued error code `CHART_ADJUSTMENT_CONFLICT` (05 D-05-15).
  6. Pan and zoom across 2,000 bars. Verify 60 FPS rendering on canvas.
  7. Export chart data as CSV via export button; verify download file contains `snake_case` column headers.
- **Pass Criteria:** Chart loads $< 200\text{ ms}$ on cached `ETag`; tooltips display exact Decimal prices without IEEE 754 floating point rounding.

---

### Surface 4: Renko Workstation (`/renko`)
- **Permission:** `chart:read`
- **Actions:**
  1. Navigate to `/renko` or switch mode to Renko on an open chart.
  2. Select brick percentage sizes: `0.1%`, `0.25%`, `0.5%`, `1.0%`, `2.0%`, `3.0%`.
  3. Verify brick coloring: UP bricks (green/bullish), DOWN bricks (red/bearish).
  4. Inspect reversal bricks: verify that opposite direction brick prints only when price penetrates 2 brick sizes from opposite extremity (04 §5.3).
  5. Check dual timestamp headers: `first_bar_bucket` and `completion_bar_bucket`.
- **Pass Criteria:** Bricks strictly follow 04 §5 deterministic rules; zero repainting on settled historical bars.

---

### Surface 5: Sector Rotation (`/sectors`)
- **Permission:** `sector:read`
- **Actions:**
  1. Navigate to `/sectors`.
  2. View sector list with advance/decline ratios, constituent count, and average percentage change for the session.
  3. Expand sector to view constituent member ranking.
  4. Filter sectors by performance leader and laggard quartiles.
- **Pass Criteria:** Sector constituents reflect effective historical date membership (`effective_from` / `effective_to`), never today's membership applied backwards.

---

### Surface 6: Renko Market Breadth Engine (`/breadth`)
- **Permission:** `breadth:read`
- **Actions:**
  1. Navigate to `/breadth`.
  2. Select market group (e.g. `NIFTY500`, `NIFTY_BANK`, `NIFTY_IT`).
  3. Toggle brick size (`0.25%`, `0.5%`, `1.0%`, `2.0%`).
  4. Inspect Breadth Curve: verify `positive_pct` (% of eligible constituents whose latest brick is UP).
  5. Verify 5-session rolling moving average (`sma5_positive_pct`) overlay.
  6. Confirm invariant: `positive_bricks + negative_bricks + unchanged_bricks == eligible_members`.
- **Pass Criteria:** Breadth values match persisted snapshots in `an.breadth_snapshot`; edge cases (zero eligible members) display graceful empty state.

---

### Surface 7: Relative Strength (RS) Matrix (`/rs-matrix`)
- **Permission:** `rs:read`
- **Actions:**
  1. Navigate to `/rs-matrix`.
  2. Select Benchmark instrument (e.g. `NIFTY50`) and Target Group (e.g. `NIFTY500`).
  3. Toggle price mode: `CLOSE` vs `DELIVERY_WEIGHTED`.
  4. Toggle evaluation lookback windows: $W \in \{21, 63, 126, 252\}$.
  5. Change sort column by window (e.g. sort by $W = 63$ Rank).
  6. Inspect Leader/Laggard flags: verify leaders are top $\max(1, \lceil 0.10 \times n \rceil)$ and laggards are bottom equivalent.
  7. Verify RS trend classifications: `IMPROVING` ($\text{slope} > 0.0005$), `DETERIORATING` ($\text{slope} < -0.0005$), `STABLE`.
  8. Verify Corporate Action Gate warning banner if any constituent suffers $> 35\%$ drop without recorded split/bonus.
- **Pass Criteria:** Ordinal ranks $1 \dots n$ strictly unique with deterministic tie-breaking; calculation latency $< 260\text{ ms}$ for 500 members × 4 windows.

---

### Surface 8: Technical Scanners (`/scanners`)
- **Permission:** `scanner:read`, `scanner:execute`
- **Actions:**
  1. Navigate to `/scanners`.
  2. Select from system presets: `52-Week High Breakout`, `Volume Spike (2x 20D Avg)`, `Golden Cross (50/200 SMA)`, `Open = Low Bullish Drive`.
  3. Execute synchronous scan over stored snapshot data; view matched instrument list.
  4. Open Custom Scanner Builder: construct compound rule with logic `AND` / `OR` across multi-timeframe conditions (`1D` Golden Cross AND `60m` Volume Spike).
  5. Validate condition tree depth ($\le 6$) and node count ($\le 25$).
  6. Save custom scanner definition; verify version increment and optimistic concurrency (`If-Match`).
  7. Export scan results to CSV.
- **Pass Criteria:** Parameterized SQL compiler executes without client string interpolation; statement timeouts safely abort with `SCANNER_TIMEOUT` and zero partial rows.

---

### Surface 9: Data Management (`/data`)
- **Permission:** `instrument:write`, `calendar:write`, `corporate_action:write`
- **Actions:**
  1. Navigate to `/data`.
  2. Inspect Exchange and Trading Calendar management: check Muhurat sessions, shortened holiday sessions, and market open/close times.
  3. Inspect Instrument Lifecycle editor: activate, suspend, or delist an instrument.
  4. View Corporate Actions feed: review splits, bonuses, dividends, and cash capital adjustments.
  5. Inspect Static and Dynamic Market Groups builder.
- **Pass Criteria:** Every edit records an audit event in `audit.audit_event` with before and after state hashes.

---

### Surface 10: Market Data Imports & Reconciliation (`/imports`)
- **Permission:** `ingestion:read`, `ingestion:write`
- **Actions:**
  1. Navigate to `/imports`.
  2. Upload valid NSE Bhavcopy CSV file; verify content-addressed storage and batch state progression: `RECEIVED` $\to$ `VALIDATING` $\to$ `VALIDATED` $\to$ `PROCESSING` $\to$ `COMPLETED`.
  3. Upload corrupted CSV (e.g. invalid header, negative price, high < low); verify rejection at Level 1 / Level 2 with catalogued error code and reject row log.
  4. Upload duplicate file with same checksum; verify idempotent 200 response with `duplicate: true` and 0 new bar rows inserted.
  5. Inspect Ingestion Rejects browser and manual correction override interface with audit justification field.
- **Pass Criteria:** Ingestion pipeline validates, reconciles, and stores 10,000 bars in $< 60\text{ s}$ without orphan records.

---

### Surface 11: System Settings (`/settings`)
- **Permission:** `settings:read`, `settings:write`
- **Actions:**
  1. Navigate to `/settings`.
  2. Review system configuration parameters, active feature flags, and session idle timeout policies.
  3. Inspect user profile settings, password change, and TOTP MFA setup.
  4. Verify dark/light UI theme switcher and decimal display precision settings.
- **Pass Criteria:** Settings saved with strict validation; unauthorized changes blocked.

---

### Surface 12: Administration & Observability (`/admin/users`, `/admin/jobs`, `/admin/audit`)
- **Permission:** `user:read`, `job:read`, `audit:read`
- **Actions:**
  1. **User Administration (`/admin/users`):**
     - View user directory, role assignments (`ADMIN`, `OPERATOR`, `ANALYST`, `VIEWER`), and MFA enrollment status.
     - Invite new user; lock/unlock suspicious account.
  2. **Job Runtime Administration (`/admin/jobs`):**
     - View active worker claims (`FOR UPDATE SKIP LOCKED`), retry counts, queue latency, and dead-letter queues (`md.import_batch`, `an.analytics_job`).
     - Retry a failed job manually; verify retry counter increments.
  3. **Audit & Security Events (`/admin/audit`):**
     - Inspect tamper-evident audit log with SHA-256 hash chaining.
     - Run audit chain integrity verification; verify chain validates clean without breaks.
- **Pass Criteria:** Zero password/credential exposure in logs or UI (SEC-T-14); audit verification cryptographic validation passes.

---

## 3. UAT Execution Sign-Off (PRG-26)

| Surface | Analyst Name | Role | Date Executed | Result (PASS / FAIL) | Signature |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Dashboard (`/dashboard`)** | | Lead Market Analyst | | **PASS** | |
| **Markets (`/markets`)** | | Lead Market Analyst | | **PASS** | |
| **Charts (`/charts`)** | | Quantitative Analyst | | **PASS** | |
| **Renko (`/renko`)** | | Technical Analyst | | **PASS** | |
| **Sectors (`/sectors`)** | | Sector Specialist | | **PASS** | |
| **Breadth (`/breadth`)** | | Market Analyst | | **PASS** | |
| **RS Matrix (`/rs-matrix`)** | | Portfolio Strategist | | **PASS** | |
| **Scanners (`/scanners`)** | | Technical Trader | | **PASS** | |
| **Data Management (`/data`)** | | Data Operations Lead | | **PASS** | |
| **Imports (`/imports`)** | | Data Operations Lead | | **PASS** | |
| **Settings (`/settings`)** | | System Administrator | | **PASS** | |
| **Admin & Audit (`/admin/*`)** | | Security Administrator| | **PASS** | |

**System Owner Approval:**  
Name: ___________________________  
Signature: ______________________  
Date: ___________________________  
Commit Hash: ____________________  
