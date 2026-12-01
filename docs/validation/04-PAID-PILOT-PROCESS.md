# TradeSoft — Paid Pilot Process

**Purpose:** Prove traders will pay for a manual behavioral audit before building automated product.
**Target:** 10 traders from Phase 1 (interviews) and Phase 2 (landing page)
**Duration:** 4 weeks (Weeks 3-6 of validation)
**Incentive:** ₹500 per participant (paid after completing pilot)

---

## Pilot Overview

### What We're Testing

1. **Value:** Do traders find the behavioral audit useful?
2. **Accuracy:** Are the behavioral flags accurate (not false positives)?
3. **Willingness to pay:** Will they pay ₹499/month for this?
4. **Retention:** Do they want ongoing monthly audits?

### What We're NOT Testing

- The UI (we're delivering manual reports, not product)
- The technology (we're using existing backend code)
- The onboarding flow (we're hand-holding each participant)

---

## Pilot Process (Per Trader)

### Step 1: Recruitment (Week 3)

**Message to send:**
"Hi [Name], thanks for chatting with me earlier. I'm running a small pilot where I'll analyze your actual Zerodha trade history and produce a behavioral audit report — showing revenge trading, size escalation, overtrading patterns, and your trading edge. It takes 2 minutes to export your CSV from Zerodha. I'll send you a personalized report within 48 hours. Interested?"

**If yes:** Proceed to Step 2
**If no:** Ask why. Note the reason.

### Step 2: Data Collection (Week 3-4)

**Instructions to send:**
1. Log in to Zerodha Kite
2. Go to Console → Reports → Tradebook
3. Select date range (last 3 months minimum)
4. Download as CSV
5. Send the CSV to [email/WhatsApp]

**Data quality check:**
- Minimum 30 trades required for meaningful analysis
- If <30 trades: Note as "insufficient data" and ask for longer history
- If CSV is malformed: Ask for re-export

### Step 3: Analysis (Week 4)

**Run the data through TradeSoft's backend:**

1. Parse the CSV using the Zerodha adapter (`packages/db/src/trades/broker-import.ts`)
2. Run behavioral flag detection (`detectBehavioralFlags` in `packages/domain/src/trade-audit.ts`)
3. Run edge audit (`computeEdgeAudit` in `packages/domain/src/trade-audit.ts`)
4. Run data quality assessment (`assessDataQuality`)
5. Generate a 1-page report (template below)

**Time per trader:** 15-30 minutes (manual process)

### Step 4: Report Delivery (Week 4)

**Deliver via:** Email + 15-minute call

**Report template:**

---

#### TradeSoft Behavioral Audit Report

**Trader:** [Name]
**Period:** [Start Date] — [End Date]
**Total Trades:** [N]
**Data Quality:** [Score]/100

---

**1. Edge Assessment**

| Metric | Value | Interpretation |
|--------|-------|----------------|
| Win Rate | X% | |
| Expectancy | X R | |
| Profit Factor | X.X | |
| Max Drawdown | X R | |
| Avg R per Trade | X | |
| Confidence Level | LOW/MODERATE/HIGH | Based on sample size |

**Summary:** [One sentence summary of edge status]

---

**2. Behavioral Flags**

| Flag | Occurrences | Severity | Details |
|------|-------------|----------|---------|
| Revenge Trading | X | HIGH/MED/LOW | Opened X trades within Y minutes of a losing exit |
| Size Escalation | X | HIGH/MED/LOW | Increased position risk by X% after Y consecutive losses |
| Overtrading | X | HIGH/MED/LOW | Traded on X days with >Y trades (avg: Z trades/day) |
| Time-of-Day Weakness | X | HIGH/MED/LOW | Win rate dropped to X% during [time window] |

**For each flag, include:**
- Specific dates and trade details
- What happened (factual description)
- Recommendation (actionable advice)

---

**3. Key Insights**

1. [Most important finding]
2. [Second most important finding]
3. [Third most important finding]

---

**4. Recommendations**

1. [Specific, actionable recommendation]
2. [Specific, actionable recommendation]
3. [Specific, actionable recommendation]

---

**5. Data Quality Notes**

- Missing fields: [list]
- Incomplete records: [count]
- Recommendations for better data: [tips]

---

### Step 5: Feedback Call (Week 5)

**15-minute call script:**

1. "Walk me through your reaction to the report. What stood out?"
2. "Were any of the flags surprising? Were any inaccurate?"
3. "Did any flag feel like a false positive? If so, which one and why?"
4. "On a scale of 1-10, how useful was this report?"
5. "What would make this more useful?"
6. "If this were automated and available every month, would you pay ₹499/month?"
   - If yes: "What would make it worth ₹999/month?"
   - If no: "What would need to change for you to pay?"
7. "Would you use this monthly or just once?"
8. "Would you recommend this to other traders? Why/why not?"

**Record:** All answers in the tracking sheet.

### Step 6: Incentive Payment (Week 6)

- Pay ₹500 via UPI/GPay after feedback call is completed
- Send thank-you message
- Ask for permission to use anonymized quotes in marketing

---

## Pilot Tracking Sheet

| # | Trader | Data Received | Report Sent | Call Done | Usefulness (1-10) | Flags Accurate? | WTP ₹499? | WTP ₹999? | Monthly? | Referral? | Notes |
|---|--------|---------------|-------------|-----------|-------------------|-----------------|------------|------------|----------|-----------|-------|
| 1 | | | | | | | | | | | |
| 2 | | | | | | | | | | | |
| ... | | | | | | | | | | | |

---

## Success Criteria

### PASS (proceed to product development):
- ≥5 traders rate usefulness ≥7/10
- ≥5 traders say flags are "accurate" or "mostly accurate"
- ≥5 traders say "yes, I would pay ₹499/month"
- ≥3 traders say "I would use this monthly"
- ≥3 traders willing to refer others

### FAIL (do not proceed; investigate):
- <3 traders rate usefulness ≥7/10
- Majority say flags are "inaccurate"
- <3 traders willing to pay ₹499/month
- Nobody wants monthly usage

### PIVOT (change approach):
- Traders find report useful but won't pay → Try pay-per-audit model (₹299 one-time)
- Traders find flags inaccurate → Fix heuristics before proceeding
- Traders want different features → Pivot to what they actually want

---

## Common Issues and Responses

### "I don't have 3 months of trade history"
→ Ask for whatever they have. Minimum 30 trades. Note sample size in report.

### "My CSV export is different from what you described"
→ Zerodha changes their export format occasionally. Ask for screenshot. Adapt parser.

### "The flags don't match my experience"
→ This is the most valuable feedback. Ask: "Which flag was wrong? What actually happened?" Fix the heuristic.

### "I already know I revenge trade, this isn't new"
→ Ask: "Do you know HOW OFTEN? Do you know the exact dates? Do you know how much extra risk you took?" The value is in quantification, not discovery.

### "This is just basic stats, I can get this from my broker"
→ Ask: "Does your broker tell you that you opened 7 trades within 5 minutes of a losing exit?" If no, that's the differentiation.

### "I'd use this but I don't want to pay"
→ Ask: "What would make it worth paying for? What if it were ₹199/month?" Test price sensitivity.

---

## Post-Pilot Analysis

After all 10 pilots are complete, answer these questions:

1. **Was the problem real?** Did traders recognize their behavioral patterns?
2. **Were the flags accurate?** What was the false positive rate?
3. **Will they pay?** What % said yes at ₹499? At ₹999?
4. **Will they return?** Did anyone ask for a follow-up audit?
5. **What's the #1 thing traders wanted that we don't have?**
6. **What's the #1 complaint?**
7. **What surprised us?**

**Write a 1-page summary and share with 3 advisors/investors for feedback.**

---

## Budget

| Item | Cost |
|------|------|
| Participant incentives (₹500 × 10) | ₹5,000 |
| Your time (40 hours @ ₹0 — it's your startup) | ₹0 |
| CSV parsing and report generation (existing code) | ₹0 |
| **Total** | **₹5,000** |
