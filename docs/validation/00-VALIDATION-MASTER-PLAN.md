# TradeSoft — Customer Validation Master Plan

**Purpose:** Execute the validation plan BEFORE building any new features. Prove that traders will pay for TradeSoft's behavioral intelligence.

**Status:** Pre-validation. No customer evidence exists yet.

**Owner:** Founder

**Timeline:** 8 weeks (Dec 2026 — Jan 2027)

---

## The Core Question

> Would a specific group of traders genuinely lose something important if TradeSoft disappeared tomorrow?

**Current answer: Unknown. We have no evidence.**

## The 5 Decision Questions

These must be answered with evidence before any further development:

1. **What painful problem do traders have that existing journals cannot solve adequately?**
   - Hypothesis: Behavioral blind spots (revenge trading, size escalation, overtrading, time-of-day weakness)
   - Status: UNVALIDATED

2. **What specific result can TradeSoft produce that a spreadsheet and ChatGPT cannot conveniently reproduce?**
   - Hypothesis: "You opened 7 trades within 5 minutes of a losing exit across 23 instances, increasing average risk by 42%"
   - Status: UNVALIDATED (behavioral flags exist in code but untested on real data)

3. **Why would someone pay ₹999/month instead of using an existing product?**
   - Hypothesis: No competitor quantifies behavioral patterns for Indian F&O traders
   - Status: UNVALIDATED

4. **What makes TradeSoft more valuable after 6 months than on day 1?**
   - Hypothesis: Accumulated trading history makes behavioral flags more accurate; switching costs increase
   - Status: UNVALIDATED

5. **How will the first 100 paying customers discover and trust TradeSoft?**
   - Hypothesis: Unknown
   - Status: UNVALIDATED — THIS IS THE BIGGEST RISK

---

## Validation Phases

### Phase 1: Customer Interviews (Weeks 1-2)

**Goal:** Understand if the behavioral blind spot problem is real and painful enough to pay for.

**Target:** 20 active F&O traders on Zerodha or Upstox
- 10 intraday F&O traders (primary segment)
- 5 swing traders
- 5 options sellers

**Recruitment channels:**
- Twitter/X: Search "Zerodha F&O trader" and DM 50 traders
- Reddit: r/IndianStockMarket, r/IndiaInvestments (post: "Building a tool to detect revenge trading — looking for 20 traders to interview")
- Telegram: Indian trading communities
- Personal network: Any trader connections

**Pass criteria:** ≥10 traders describe behavioral blind spots as a significant problem they want solved
**Fail criteria:** <5 traders care about behavioral patterns; they only care about P&L

### Phase 2: Landing Page Test (Weeks 2-3)

**Goal:** Test if the positioning resonates enough to capture contact info.

**Setup:**
- Single-page site (Carrd or Webflow, ₹0-500/month)
- Headline: "Find out if you're revenge trading. Know if your strategy has an edge."
- Subheadline: "Upload your Zerodha trade history. Get a behavioral audit in 2 minutes."
- CTA: "Get my free audit" → email capture
- No product, no dashboard, no signup

**Traffic:**
- Twitter/X organic posts (3-5 posts about behavioral trading patterns)
- Reddit post in r/IndianStockMarket
- Telegram group posts
- Target: 500 unique visitors

**Pass criteria:** ≥5% email capture rate (25+ emails)
**Fail criteria:** <2% email capture rate

### Phase 3: Paid Pilot (Weeks 3-6)

**Goal:** Prove traders will pay for a manual behavioral audit.

**Process:**
1. Take 10 traders from Phase 1/2 who expressed interest
2. Ask each to export their Zerodha CSV trade history
3. Run their data through TradeSoft's behavioral flag engine manually
4. Produce a 1-page audit report with flags, occurrence counts, and recommendations
5. Present the report in a 15-minute call
6. Ask: "If this were automated and available every month, would you pay ₹499/month?"
7. Ask: "What would make this worth ₹999/month?"

**Pass criteria:** ≥5 traders say "yes, I would pay ₹499/month"
**Fail criteria:** <3 traders willing to pay

### Phase 4: Pricing Validation (Weeks 4-6)

**Goal:** Determine optimal price point.

**Method:** Van Westendorp Price Sensitivity Meter
- Ask 20+ traders four questions:
  1. At what price would this be too expensive to consider?
  2. At what price would this be expensive but you'd still consider it?
  3. At what price would this be a bargain?
  4. At what price would this be so cheap you'd question the quality?

**Pass criteria:** Clear price acceptance range emerges (e.g., ₹399-₹799)
**Fail criteria:** No consensus; traders think it should be free

### Phase 5: Retention Test (Weeks 5-8)

**Goal:** Prove traders return to the tool after initial curiosity.

**Process:**
1. Give 5 traders free access to TradeSoft (automated behavioral audit)
2. Track weekly usage for 4 weeks
3. Measure: Do they upload new trades? Do they check flags? Do they return?

**Pass criteria:** ≥3 traders use the tool weekly for 4 consecutive weeks
**Fail criteria:** <2 traders return after week 1

---

## Kill Criteria

**Kill TradeSoft if ANY of these are true:**

1. <3 traders willing to pay after 20 interviews
2. Behavioral flags rated "inaccurate" by majority of pilot participants
3. CAC > ₹5,000 with no organic acquisition channel
4. <2% landing page conversion rate after 500 visitors
5. <3 traders willing to pay ₹499/month after paid pilot
6. No trader returns to the tool after initial use (retention cliff)

## Pivot Conditions

**Pivot to "Broker-agnostic trading analytics" if:**
- Traders care about performance stats but not behavioral flags
- Competitors' behavioral features are good enough
- The Indian market is too price-sensitive for behavioral intelligence

**Pivot to "Trading education/coaching tools" (B2B) if:**
- Individual traders won't pay but trading coaches will
- The behavioral flag engine is better as a coaching tool than a self-service product

**Pivot to "Market data platform" if:**
- The trading journal/analytics angle fails
- The anomaly detection / market scanning angle has more traction

---

## Evidence Tracker

| Question | Status | Evidence | Date |
|----------|--------|----------|------|
| Problem exists? | UNVALIDATED | — | — |
| Traders will pay? | UNVALIDATED | — | — |
| Behavioral flags accurate? | UNVALIDATED | — | — |
| Distribution channel exists? | UNVALIDATED | — | — |
| Retention after initial use? | UNVALIDATED | — | — |
| Optimal price point? | UNVALIDATED | — | — |

---

## What NOT to Do During Validation

1. Do NOT build new features
2. Do NOT add more screens
3. Do NOT improve the UI
4. Do NOT add more broker integrations
5. Do NOT build the "15 features" roadmap
6. Do NOT spend money on ads
7. Do NOT hire anyone
8. Do NOT create a company entity yet

**Focus 100% on talking to traders and proving they will pay.**

---

## Budget

| Item | Cost |
|------|------|
| Landing page (Carrd) | ₹0-500/month |
| Interview incentives (₹200 Amazon gift card × 20) | ₹4,000 |
| Paid pilot incentives (₹500 × 10) | ₹5,000 |
| Domain name | ₹500/year |
| **Total validation budget** | **₹9,500-10,000** |

**Do NOT spend more than ₹10,000 on validation. If the idea works, revenue will fund further development.**
