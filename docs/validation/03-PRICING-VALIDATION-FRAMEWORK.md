# TradeSoft — Pricing Validation Framework

**Purpose:** Determine what traders will actually pay for behavioral trading intelligence.
**Method:** Van Westendorp Price Sensitivity Meter + Conjoint analysis
**Sample:** 20+ active F&O traders

---

## Van Westendorp Script

Ask these 4 questions to each trader (in this order):

### Question 1: Too Expensive
"At what monthly price would TradeSoft be so expensive that you would not consider buying it at all?"

**Record:** ₹___/month

### Question 2: Expensive but Consider
"At what monthly price would TradeSoft be getting expensive, but you would still consider buying it?"

**Record:** ₹___/month

### Question 3: Bargain
"At what monthly price would TradeSoft be a bargain — a great buy for the money?"

**Record:** ₹___/month

### Question 4: Too Cheap
"At what monthly price would TradeSoft be so cheap that you would question the quality and not buy it?"

**Record:** ₹___/month

---

## Analysis Method

### Step 1: Plot the curves

For each price point, calculate:
- % of respondents who said "too expensive" at or below that price
- % of respondents who said "expensive but consider" at or below that price
- % of respondents who said "bargain" at or above that price
- % of respondents who said "too cheap" at or above that price

### Step 2: Find the intersection points

| Point | Definition | Formula |
|-------|-----------|---------|
| PMC (Point of Marginal Cheapness) | Where "too cheap" crosses "expensive" | Lower bound of acceptable price |
| PME (Point of Marginal Expensiveness) | Where "too expensive" crosses "bargain" | Upper bound of acceptable price |
| OPP (Optimal Price Point) | Where "too expensive" crosses "too cheap" | Price that maximizes revenue |
| IDP (Indifference Price Point) | Where "expensive" crosses "bargain" | Price where equal % find it expensive vs bargain |

### Step 3: Determine price range

**Acceptable price range:** PMC to PME
**Optimal price:** OPP
**Revenue-maximizing price:** Somewhere between OPP and IDP

---

## Pricing Hypotheses to Test

### Hypothesis A: ₹499/month (Low price, high volume)
- **Rationale:** Low barrier to entry for price-sensitive Indian traders
- **Risk:** May signal low quality; may not cover acquisition costs
- **Target:** 1000+ subscribers at ₹499 = ₹4.99L/month

### Hypothesis B: ₹999/month (Mid price, balanced)
- **Rationale:** Aligns with competitor pricing (TradeZella $29/mo ≈ ₹2,400/mo)
- **Risk:** May be too expensive for Indian market
- **Target:** 500 subscribers at ₹999 = ₹4.99L/month

### Hypothesis C: ₹1,999/month (Premium, low volume)
- **Rationale:** Positions as premium tool for serious traders
- **Risk:** Very high price sensitivity in Indian market
- **Target:** 250 subscribers at ₹1,999 = ₹4.99L/month

### Hypothesis D: Freemium (Free basic + ₹499/month premium)
- **Rationale:** Lower barrier; free tier drives adoption; premium tier captures value
- **Risk:** Free tier may cannibalize paid; unclear what's "premium" enough to pay for
- **Target:** 5,000 free users → 5% conversion = 250 paid at ₹499 = ₹1.25L/month

---

## Feature-Price Conjoint Analysis

Ask traders to rank these feature bundles by willingness to pay:

### Bundle 1: "Basic Audit" — ₹299/month
- Broker CSV import (Zerodha)
- Basic edge audit (win rate, expectancy, profit factor)
- Data quality score

### Bundle 2: "Behavioral Intelligence" — ₹499/month
- Everything in Bundle 1
- Behavioral flags (revenge trading, size escalation, overtrading, time-of-day)
- Occurrence counts and dates
- Recommendations

### Bundle 3: "Full Analytics" — ₹999/month
- Everything in Bundle 2
- Trading progress (period-over-period comparison)
- Risk-adjusted metrics (Sharpe, Sortino, Calmar)
- Portfolio risk dashboard
- Alert rules

### Bundle 4: "Professional" — ₹1,999/month
- Everything in Bundle 3
- Multi-broker support
- Coach dashboard (for trading coaches)
- API access
- Priority support

**Ask:** "Which bundle would you buy? Which is the best value? Which is overpriced?"

---

## Pricing Sensitivity Questions

After Van Westendorp, ask these follow-up questions:

1. "If TradeSoft cost ₹499/month, what would make it clearly worth that price?"
2. "If TradeSoft cost ₹999/month, what would need to be included?"
3. "What's the most you've ever paid for a trading tool or subscription?"
4. "What trading tools do you currently pay for? How much?"
5. "If a free alternative existed with 80% of the features, would you still pay?"

---

## Revenue Model Options

### Option 1: Pure Subscription
- ₹499/month or ₹4,999/year (2 months free)
- Simple, predictable
- Risk: Churn if value isn't ongoing

### Option 2: Freemium
- Free: 50 trades/month, basic stats
- Premium: Unlimited trades, behavioral flags, progress tracking
- Risk: Free tier may be "good enough"

### Option 3: Pay-per-Audit
- ₹299 per behavioral audit (one-time)
- No subscription commitment
- Risk: No recurring revenue; traders may audit once and leave

### Option 4: Tiered
- Free: Basic stats
- Pro: ₹499/month (behavioral flags + progress)
- Team: ₹1,999/month (coach dashboard + multi-user)
- Risk: Complexity; may confuse

---

## Decision Matrix

After collecting data from 20+ traders, fill this in:

| Metric | Value |
|--------|-------|
| Median "too expensive" price | ₹___ |
| Median "expensive but consider" price | ₹___ |
| Median "bargain" price | ₹___ |
| Median "too cheap" price | ₹___ |
| PMC (lower bound) | ₹___ |
| PME (upper bound) | ₹___ |
| OPP (optimal price point) | ₹___ |
| IDP (indifference price point) | ₹___ |
| Most preferred bundle | Bundle ___ |
| % willing to pay ₹499+ | ___% |
| % willing to pay ₹999+ | ___% |
| Most common objection | |

---

## Go/No-Go Decision

### GO if:
- PMC ≥ ₹299 (traders accept at least ₹299)
- ≥5 traders willing to pay ₹499+/month
- OPP ≥ ₹399
- Most preferred bundle is Bundle 2 or higher (behavioral intelligence)

### NO-GO if:
- PMC < ₹199 (traders think it should be nearly free)
- <3 traders willing to pay ₹499+/month
- OPP < ₹299
- Most preferred bundle is Bundle 1 (basic stats only — commodity)

### PIVOT if:
- Traders willing to pay but only for Bundle 1 (basic stats)
- → Pivot to "broker-agnostic trading analytics" competing on Indian market correctness

---

## Pricing Validation Tracking Sheet

| # | Trader | Too Expensive | Expensive | Bargain | Too Cheap | Preferred Bundle | Notes |
|---|--------|---------------|-----------|---------|-----------|------------------|-------|
| 1 | | | | | | | |
| 2 | | | | | | | |
| ... | | | | | | | |

**After 20 responses, calculate medians and make go/no-go decision.**
